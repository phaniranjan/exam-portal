-- Migration: 021_unified_student_analytics.sql
-- Description: Phase 3.3.4.1 Read-Only Unified Student Performance & Learning Analytics RPCs.
--
-- Security & Provenance Architecture:
--   1. All RPCs are read-only STABLE SECURITY INVOKER with fixed search_path = public, pg_temp.
--   2. Execute is REVOKED from PUBLIC, anon, and authenticated and GRANTED solely to
--      service_role. Because service_role bypasses PostgreSQL RLS (auth.uid() = NULL),
--      the Next.js API route MUST authenticate the student via opaque session cookie and
--      construct an actor-bound repository enforcing student_user_id = actorUserId before
--      calling these RPCs.
--   3. Uses UNION ALL across persisted formal evaluations (user_attempts + current
--      attempt_evaluations) and evaluated practice drills (student_practice_sessions),
--      never deduplicating coincidentally matching scores/timestamps and never touching
--      answer keys or recalculating historical evaluations.
--   4. Subject-filtered practice KPIs filter strictly by subject_id, whereas overall mock
--      KPIs retain complete persisted mock evaluations (never misrepresenting full-paper
--      scores as single-subject scores). Legacy aggregate-only or unattributed items are
--      retained in overall history/KPIs with explicit provenance_status and excluded from
--      verified subject-level trends.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Covering index for cursor-paginated practice history (evaluated_at DESC, id ASC)
CREATE INDEX IF NOT EXISTS idx_sps_user_evaluated_cursor
  ON public.student_practice_sessions (user_id, evaluated_at DESC, id ASC)
  WHERE status = 'EVALUATED';

-- ============================================================================
-- 1. RPC: public.get_student_unified_analytics_summary(...)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_student_unified_analytics_summary(
  p_student_user_id UUID,
  p_exam_slug TEXT DEFAULT NULL,
  p_target_class INT DEFAULT NULL,
  p_subject_id UUID DEFAULT NULL,
  p_activity_kind TEXT DEFAULT 'ALL',
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
  mock_attempts_count INT,
  practice_sessions_count INT,
  combined_completed_count INT,
  average_score_percentage NUMERIC,
  average_accuracy NUMERIC,
  total_answered_questions INT,
  mock_completed_count INT,
  mock_average_score_percentage NUMERIC,
  mock_accuracy NUMERIC,
  mock_answered_questions INT,
  mock_correct_count INT,
  mock_incorrect_count INT,
  mock_unanswered_count INT,
  mock_best_percentage NUMERIC,
  mock_latest_percentage NUMERIC,
  mock_latest_evaluated_at TIMESTAMPTZ,
  practice_completed_count INT,
  practice_average_score_percentage NUMERIC,
  practice_accuracy NUMERIC,
  practice_answered_questions INT,
  practice_correct_count INT,
  practice_incorrect_count INT,
  practice_unanswered_count INT,
  practice_best_percentage NUMERIC,
  practice_latest_percentage NUMERIC,
  practice_latest_evaluated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_exam_slug TEXT;
  v_activity_filter TEXT;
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

  v_activity_filter := upper(COALESCE(NULLIF(btrim(p_activity_kind), ''), 'ALL'));
  IF v_activity_filter NOT IN ('ALL', 'MOCK_ONLY', 'PRACTICE_ONLY') THEN
    RAISE EXCEPTION 'Invalid activityKind filter "%"', v_activity_filter USING ERRCODE = 'P0400';
  END IF;

  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RAISE EXCEPTION 'fromDate must not be after toDate' USING ERRCODE = 'P0400';
  END IF;

  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_student_user_id THEN
    RAISE EXCEPTION 'Cross-student unified analytics access is forbidden' USING ERRCODE = 'P0403';
  END IF;

  RETURN QUERY
  WITH current_mock_evals AS (
    SELECT DISTINCT ON (ua.id)
      ua.id AS row_id,
      COALESCE(ae.evaluated_at, ua.evaluated_at, ua.submitted_at) AS eff_evaluated_at,
      ae.id AS eval_id,
      COALESCE(ae.total_score, 0)::numeric AS total_score,
      COALESCE(ae.max_score, 0)::numeric AS max_score,
      ae.percentage AS raw_percentage,
      ae.accuracy AS raw_accuracy,
      ae.correct_count AS raw_correct,
      ae.incorrect_count AS raw_incorrect,
      ae.unanswered_count AS raw_unanswered
    FROM public.user_attempts ua
    JOIN public.test_papers tp ON tp.id = ua.paper_id
    LEFT JOIN public.exams e ON e.id = tp.exam_id
    JOIN public.attempt_evaluations ae
      ON ae.attempt_id = ua.id
     AND ae.is_current = true
    WHERE v_activity_filter IN ('ALL', 'MOCK_ONLY')
      AND ua.user_id = p_student_user_id
      AND (auth.uid() IS NULL OR ua.user_id = auth.uid())
      AND ua.status = 'EVALUATED'
      AND (v_exam_slug IS NULL OR LOWER(e.slug) = v_exam_slug)
      AND (p_target_class IS NULL OR tp.target_class = p_target_class)
      AND (p_from IS NULL OR COALESCE(ae.evaluated_at, ua.evaluated_at, ua.submitted_at) >= p_from)
      AND (p_to IS NULL OR COALESCE(ae.evaluated_at, ua.evaluated_at, ua.submitted_at) <= p_to)
    ORDER BY ua.id, ae.evaluation_revision DESC, ae.evaluated_at DESC
  ),
  mock_item_counts AS (
    SELECT
      aei.evaluation_id,
      COUNT(*)::int AS item_cnt,
      COUNT(*) FILTER (WHERE aei.status = 'correct')::int AS item_correct,
      COUNT(*) FILTER (WHERE aei.status = 'incorrect')::int AS item_incorrect,
      COUNT(*) FILTER (WHERE aei.status = 'unanswered')::int AS item_unanswered
    FROM current_mock_evals cme
    JOIN public.attempt_evaluation_items aei ON aei.evaluation_id = cme.eval_id
    GROUP BY aei.evaluation_id
  ),
  mock_rows AS (
    SELECT
      cme.row_id,
      'MOCK'::text AS cat,
      cme.eff_evaluated_at,
      CASE
        WHEN cme.max_score > 0
          THEN ROUND(COALESCE(cme.raw_percentage, (cme.total_score / cme.max_score) * 100), 2)
        ELSE 0::numeric
      END AS eff_percentage,
      CASE
        WHEN COALESCE(mic.item_cnt, 0) > 0 THEN mic.item_correct
        ELSE COALESCE(cme.raw_correct, 0)
      END AS eff_correct,
      CASE
        WHEN COALESCE(mic.item_cnt, 0) > 0 THEN mic.item_incorrect
        ELSE COALESCE(cme.raw_incorrect, 0)
      END AS eff_incorrect,
      CASE
        WHEN COALESCE(mic.item_cnt, 0) > 0 THEN mic.item_unanswered
        ELSE COALESCE(cme.raw_unanswered, 0)
      END AS eff_unanswered
    FROM current_mock_evals cme
    LEFT JOIN mock_item_counts mic ON mic.evaluation_id = cme.eval_id
  ),
  practice_rows AS (
    SELECT
      sps.id AS row_id,
      'PRACTICE'::text AS cat,
      sps.evaluated_at AS eff_evaluated_at,
      CASE
        WHEN COALESCE(sps.max_score, 0) > 0
          THEN ROUND(COALESCE(sps.percentage, (sps.total_score / sps.max_score) * 100), 2)
        ELSE 0::numeric
      END AS eff_percentage,
      COALESCE(sps.correct_count, 0)::int AS eff_correct,
      COALESCE(sps.incorrect_count, 0)::int AS eff_incorrect,
      COALESCE(sps.unanswered_count, 0)::int AS eff_unanswered
    FROM public.student_practice_sessions sps
    LEFT JOIN public.exams e ON e.id = sps.exam_id
    WHERE v_activity_filter IN ('ALL', 'PRACTICE_ONLY')
      AND sps.user_id = p_student_user_id
      AND (auth.uid() IS NULL OR sps.user_id = auth.uid())
      AND sps.status = 'EVALUATED'
      AND (v_exam_slug IS NULL OR LOWER(e.slug) = v_exam_slug)
      AND (p_target_class IS NULL OR sps.target_class = p_target_class)
      AND (p_subject_id IS NULL OR sps.subject_id = p_subject_id)
      AND (p_from IS NULL OR sps.evaluated_at >= p_from)
      AND (p_to IS NULL OR sps.evaluated_at <= p_to)
  ),
  combined_rows AS (
    SELECT * FROM mock_rows
    UNION ALL
    SELECT * FROM practice_rows
  ),
  mock_agg AS (
    SELECT
      COUNT(*)::int AS cnt,
      COALESCE(ROUND(AVG(eff_percentage), 2), 0::numeric) AS avg_pct,
      COALESCE(SUM(eff_correct + eff_incorrect), 0)::int AS ans_cnt,
      COALESCE(SUM(eff_correct), 0)::int AS cor_cnt,
      COALESCE(SUM(eff_incorrect), 0)::int AS inc_cnt,
      COALESCE(SUM(eff_unanswered), 0)::int AS unans_cnt,
      MAX(eff_percentage) AS best_pct,
      (SELECT mr2.eff_percentage FROM mock_rows mr2 ORDER BY mr2.eff_evaluated_at DESC, mr2.row_id ASC LIMIT 1) AS latest_pct,
      MAX(eff_evaluated_at) AS latest_at
    FROM mock_rows
  ),
  practice_agg AS (
    SELECT
      COUNT(*)::int AS cnt,
      COALESCE(ROUND(AVG(eff_percentage), 2), 0::numeric) AS avg_pct,
      COALESCE(SUM(eff_correct + eff_incorrect), 0)::int AS ans_cnt,
      COALESCE(SUM(eff_correct), 0)::int AS cor_cnt,
      COALESCE(SUM(eff_incorrect), 0)::int AS inc_cnt,
      COALESCE(SUM(eff_unanswered), 0)::int AS unans_cnt,
      MAX(eff_percentage) AS best_pct,
      (SELECT pr2.eff_percentage FROM practice_rows pr2 ORDER BY pr2.eff_evaluated_at DESC, pr2.row_id ASC LIMIT 1) AS latest_pct,
      MAX(eff_evaluated_at) AS latest_at
    FROM practice_rows
  ),
  combined_agg AS (
    SELECT
      COUNT(*)::int AS cnt,
      COALESCE(ROUND(AVG(eff_percentage), 2), 0::numeric) AS avg_pct,
      COALESCE(SUM(eff_correct + eff_incorrect), 0)::int AS ans_cnt,
      COALESCE(SUM(eff_correct), 0)::int AS cor_cnt
    FROM combined_rows
  )
  SELECT
    ma.cnt AS mock_attempts_count,
    pa.cnt AS practice_sessions_count,
    ca.cnt AS combined_completed_count,
    ca.avg_pct AS average_score_percentage,
    CASE
      WHEN ca.ans_cnt > 0 THEN ROUND((ca.cor_cnt::numeric / ca.ans_cnt::numeric) * 100, 2)
      ELSE 0::numeric
    END AS average_accuracy,
    ca.ans_cnt AS total_answered_questions,
    ma.cnt AS mock_completed_count,
    ma.avg_pct AS mock_average_score_percentage,
    CASE
      WHEN ma.ans_cnt > 0 THEN ROUND((ma.cor_cnt::numeric / ma.ans_cnt::numeric) * 100, 2)
      ELSE 0::numeric
    END AS mock_accuracy,
    ma.ans_cnt AS mock_answered_questions,
    ma.cor_cnt AS mock_correct_count,
    ma.inc_cnt AS mock_incorrect_count,
    ma.unans_cnt AS mock_unanswered_count,
    ma.best_pct AS mock_best_percentage,
    ma.latest_pct AS mock_latest_percentage,
    ma.latest_at AS mock_latest_evaluated_at,
    pa.cnt AS practice_completed_count,
    pa.avg_pct AS practice_average_score_percentage,
    CASE
      WHEN pa.ans_cnt > 0 THEN ROUND((pa.cor_cnt::numeric / pa.ans_cnt::numeric) * 100, 2)
      ELSE 0::numeric
    END AS practice_accuracy,
    pa.ans_cnt AS practice_answered_questions,
    pa.cor_cnt AS practice_correct_count,
    pa.inc_cnt AS practice_incorrect_count,
    pa.unans_cnt AS practice_unanswered_count,
    pa.best_pct AS practice_best_percentage,
    pa.latest_pct AS practice_latest_percentage,
    pa.latest_at AS practice_latest_evaluated_at
  FROM mock_agg ma, practice_agg pa, combined_agg ca;
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_unified_analytics_summary(UUID, TEXT, INT, UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_student_unified_analytics_summary(UUID, TEXT, INT, UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ)
  TO service_role;

-- ============================================================================
-- 2. RPC: public.list_student_unified_activity_history(...)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.list_student_unified_activity_history(
  p_student_user_id UUID,
  p_exam_slug TEXT DEFAULT NULL,
  p_target_class INT DEFAULT NULL,
  p_subject_id UUID DEFAULT NULL,
  p_activity_kind TEXT DEFAULT 'ALL',
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_cursor_evaluated_at TIMESTAMPTZ DEFAULT NULL,
  p_cursor_activity_kind TEXT DEFAULT NULL,
  p_cursor_id UUID DEFAULT NULL,
  p_limit INT DEFAULT 20
)
RETURNS TABLE (
  id UUID,
  activity_kind TEXT,
  title TEXT,
  exam_slug TEXT,
  exam_name TEXT,
  target_class INT,
  paper_id UUID,
  subject_id UUID,
  subject_slug TEXT,
  subject_name TEXT,
  submission_reason TEXT,
  started_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  evaluated_at TIMESTAMPTZ,
  time_taken_seconds INT,
  total_score NUMERIC,
  max_score NUMERIC,
  percentage NUMERIC,
  accuracy NUMERIC,
  correct_count INT,
  incorrect_count INT,
  unanswered_count INT,
  evaluation_revision INT,
  provenance_status TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_exam_slug TEXT;
  v_activity_filter TEXT;
  v_limit INT;
  v_has_cursor BOOLEAN;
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

  v_activity_filter := upper(COALESCE(NULLIF(btrim(p_activity_kind), ''), 'ALL'));
  IF v_activity_filter NOT IN ('ALL', 'MOCK_ONLY', 'PRACTICE_ONLY') THEN
    RAISE EXCEPTION 'Invalid activityKind filter "%"', v_activity_filter USING ERRCODE = 'P0400';
  END IF;

  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RAISE EXCEPTION 'fromDate must not be after toDate' USING ERRCODE = 'P0400';
  END IF;

  v_limit := COALESCE(p_limit, 20);
  IF v_limit < 1 OR v_limit > 51 THEN
    RAISE EXCEPTION 'limit must be between 1 and 51' USING ERRCODE = 'P0400';
  END IF;

  v_has_cursor := p_cursor_evaluated_at IS NOT NULL OR p_cursor_activity_kind IS NOT NULL OR p_cursor_id IS NOT NULL;
  IF v_has_cursor THEN
    IF p_cursor_evaluated_at IS NULL OR p_cursor_activity_kind IS NULL OR p_cursor_id IS NULL THEN
      RAISE EXCEPTION 'All cursor tuple components (evaluatedAt, activityKind, id) are required' USING ERRCODE = 'P0400';
    END IF;
    IF p_cursor_activity_kind NOT IN ('GENERATED_MOCK', 'HISTORICAL_PAPER', 'SUBJECT_PRACTICE') THEN
      RAISE EXCEPTION 'Invalid cursor activityKind "%"', p_cursor_activity_kind USING ERRCODE = 'P0400';
    END IF;
  END IF;

  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_student_user_id THEN
    RAISE EXCEPTION 'Cross-student unified activity history access is forbidden' USING ERRCODE = 'P0403';
  END IF;

  RETURN QUERY
  WITH current_mock_evals AS (
    SELECT DISTINCT ON (ua.id)
      ua.id AS row_id,
      CASE
        WHEN tp.paper_origin = 'GENERATED_MOCK' THEN 'GENERATED_MOCK'::text
        ELSE 'HISTORICAL_PAPER'::text
      END AS act_kind,
      tp.title AS paper_title,
      e.slug AS ex_slug,
      e.name AS ex_name,
      tp.target_class::int AS t_class,
      ua.paper_id AS p_id,
      ua.submission_reason AS sub_reason,
      ua.started_at AS st_at,
      ua.submitted_at AS sub_at,
      COALESCE(ae.evaluated_at, ua.evaluated_at, ua.submitted_at) AS eval_at,
      ae.id AS eval_id,
      COALESCE(ae.evaluation_revision, 1)::int AS eval_rev,
      COALESCE(ae.total_score, 0)::numeric AS tot_score,
      COALESCE(ae.max_score, 0)::numeric AS m_score,
      ae.percentage AS raw_pct,
      ae.accuracy AS raw_acc,
      ae.correct_count AS raw_cor,
      ae.incorrect_count AS raw_inc,
      ae.unanswered_count AS raw_unans
    FROM public.user_attempts ua
    JOIN public.test_papers tp ON tp.id = ua.paper_id
    LEFT JOIN public.exams e ON e.id = tp.exam_id
    JOIN public.attempt_evaluations ae
      ON ae.attempt_id = ua.id
     AND ae.is_current = true
    WHERE v_activity_filter IN ('ALL', 'MOCK_ONLY')
      AND p_subject_id IS NULL
      AND ua.user_id = p_student_user_id
      AND (auth.uid() IS NULL OR ua.user_id = auth.uid())
      AND ua.status = 'EVALUATED'
      AND (v_exam_slug IS NULL OR LOWER(e.slug) = v_exam_slug)
      AND (p_target_class IS NULL OR tp.target_class = p_target_class)
      AND (p_from IS NULL OR COALESCE(ae.evaluated_at, ua.evaluated_at, ua.submitted_at) >= p_from)
      AND (p_to IS NULL OR COALESCE(ae.evaluated_at, ua.evaluated_at, ua.submitted_at) <= p_to)
    ORDER BY ua.id, ae.evaluation_revision DESC, ae.evaluated_at DESC
  ),
  mock_item_prov AS (
    SELECT
      aei.evaluation_id,
      COUNT(*)::int AS item_cnt,
      COUNT(*) FILTER (WHERE aei.question_version_id IS NOT NULL AND aei.answer_key_id IS NOT NULL)::int AS full_prov_cnt,
      COUNT(*) FILTER (WHERE aei.status = 'correct')::int AS item_cor,
      COUNT(*) FILTER (WHERE aei.status = 'incorrect')::int AS item_inc,
      COUNT(*) FILTER (WHERE aei.status = 'unanswered')::int AS item_unans
    FROM current_mock_evals cme
    JOIN public.attempt_evaluation_items aei ON aei.evaluation_id = cme.eval_id
    GROUP BY aei.evaluation_id
  ),
  mock_history AS (
    SELECT
      cme.row_id AS id,
      cme.act_kind AS activity_kind,
      cme.paper_title AS title,
      cme.ex_slug AS exam_slug,
      cme.ex_name AS exam_name,
      cme.t_class AS target_class,
      cme.p_id AS paper_id,
      NULL::uuid AS subject_id,
      NULL::text AS subject_slug,
      NULL::text AS subject_name,
      cme.sub_reason AS submission_reason,
      cme.st_at AS started_at,
      cme.sub_at AS submitted_at,
      cme.eval_at AS evaluated_at,
      CASE
        WHEN cme.st_at IS NOT NULL AND COALESCE(cme.sub_at, cme.eval_at) >= cme.st_at
          THEN EXTRACT(EPOCH FROM (COALESCE(cme.sub_at, cme.eval_at) - cme.st_at))::int
        ELSE 0
      END AS time_taken_seconds,
      cme.tot_score AS total_score,
      cme.m_score AS max_score,
      CASE
        WHEN cme.m_score > 0
          THEN ROUND(COALESCE(cme.raw_pct, (cme.tot_score / cme.m_score) * 100), 2)
        ELSE 0::numeric
      END AS percentage,
      CASE
        WHEN COALESCE(mip.item_cnt, 0) > 0 THEN
          CASE
            WHEN (mip.item_cor + mip.item_inc) > 0
              THEN ROUND((mip.item_cor::numeric / (mip.item_cor + mip.item_inc)::numeric) * 100, 2)
            ELSE 0::numeric
          END
        ELSE ROUND(COALESCE(cme.raw_acc, 0), 2)
      END AS accuracy,
      CASE WHEN COALESCE(mip.item_cnt, 0) > 0 THEN mip.item_cor ELSE COALESCE(cme.raw_cor, 0) END AS correct_count,
      CASE WHEN COALESCE(mip.item_cnt, 0) > 0 THEN mip.item_inc ELSE COALESCE(cme.raw_inc, 0) END AS incorrect_count,
      CASE WHEN COALESCE(mip.item_cnt, 0) > 0 THEN mip.item_unans ELSE COALESCE(cme.raw_unans, 0) END AS unanswered_count,
      cme.eval_rev AS evaluation_revision,
      CASE
        WHEN COALESCE(mip.item_cnt, 0) = 0 THEN 'LEGACY_AGGREGATE_ONLY'::text
        WHEN mip.full_prov_cnt = mip.item_cnt THEN 'COMPLETE'::text
        ELSE 'PARTIAL'::text
      END AS provenance_status
    FROM current_mock_evals cme
    LEFT JOIN mock_item_prov mip ON mip.evaluation_id = cme.eval_id
  ),
  practice_item_prov AS (
    SELECT
      spsi.session_id,
      COUNT(*)::int AS item_cnt,
      COUNT(*) FILTER (WHERE spsi.question_version_id IS NOT NULL AND spsi.answer_key_id IS NOT NULL)::int AS full_prov_cnt
    FROM public.student_practice_session_items spsi
    JOIN public.student_practice_sessions sps2 ON sps2.id = spsi.session_id
    WHERE v_activity_filter IN ('ALL', 'PRACTICE_ONLY')
      AND sps2.user_id = p_student_user_id
      AND sps2.status = 'EVALUATED'
    GROUP BY spsi.session_id
  ),
  practice_history AS (
    SELECT
      sps.id AS id,
      'SUBJECT_PRACTICE'::text AS activity_kind,
      (s.name || ' Practice')::text AS title,
      e.slug AS exam_slug,
      e.name AS exam_name,
      sps.target_class::int AS target_class,
      NULL::uuid AS paper_id,
      sps.subject_id,
      s.slug AS subject_slug,
      s.name AS subject_name,
      sps.submission_reason,
      sps.started_at,
      sps.submitted_at,
      sps.evaluated_at,
      CASE
        WHEN COALESCE(sps.submitted_at, sps.evaluated_at) >= sps.started_at
          THEN EXTRACT(EPOCH FROM (COALESCE(sps.submitted_at, sps.evaluated_at) - sps.started_at))::int
        ELSE 0
      END AS time_taken_seconds,
      COALESCE(sps.total_score, 0)::numeric AS total_score,
      COALESCE(sps.max_score, 0)::numeric AS max_score,
      ROUND(COALESCE(sps.percentage, 0), 2) AS percentage,
      ROUND(COALESCE(sps.accuracy, 0), 2) AS accuracy,
      COALESCE(sps.correct_count, 0)::int AS correct_count,
      COALESCE(sps.incorrect_count, 0)::int AS incorrect_count,
      COALESCE(sps.unanswered_count, 0)::int AS unanswered_count,
      1::int AS evaluation_revision,
      CASE
        WHEN COALESCE(pip.item_cnt, 0) > 0 AND pip.full_prov_cnt = pip.item_cnt THEN 'COMPLETE'::text
        ELSE 'PARTIAL'::text
      END AS provenance_status
    FROM public.student_practice_sessions sps
    JOIN public.subjects s ON s.id = sps.subject_id
    LEFT JOIN public.exams e ON e.id = sps.exam_id
    LEFT JOIN practice_item_prov pip ON pip.session_id = sps.id
    WHERE v_activity_filter IN ('ALL', 'PRACTICE_ONLY')
      AND sps.user_id = p_student_user_id
      AND (auth.uid() IS NULL OR sps.user_id = auth.uid())
      AND sps.status = 'EVALUATED'
      AND (v_exam_slug IS NULL OR LOWER(e.slug) = v_exam_slug)
      AND (p_target_class IS NULL OR sps.target_class = p_target_class)
      AND (p_subject_id IS NULL OR sps.subject_id = p_subject_id)
      AND (p_from IS NULL OR sps.evaluated_at >= p_from)
      AND (p_to IS NULL OR sps.evaluated_at <= p_to)
  ),
  unified AS (
    SELECT * FROM mock_history
    UNION ALL
    SELECT * FROM practice_history
  )
  SELECT
    u.id,
    u.activity_kind,
    u.title,
    u.exam_slug,
    u.exam_name,
    u.target_class,
    u.paper_id,
    u.subject_id,
    u.subject_slug,
    u.subject_name,
    u.submission_reason,
    u.started_at,
    u.submitted_at,
    u.evaluated_at,
    u.time_taken_seconds,
    u.total_score,
    u.max_score,
    u.percentage,
    u.accuracy,
    u.correct_count,
    u.incorrect_count,
    u.unanswered_count,
    u.evaluation_revision,
    u.provenance_status
  FROM unified u
  WHERE NOT v_has_cursor
    OR (
      u.evaluated_at < p_cursor_evaluated_at
      OR (
        u.evaluated_at = p_cursor_evaluated_at
        AND (
          u.activity_kind > p_cursor_activity_kind
          OR (u.activity_kind = p_cursor_activity_kind AND u.id > p_cursor_id)
        )
      )
    )
  ORDER BY u.evaluated_at DESC, u.activity_kind ASC, u.id ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.list_student_unified_activity_history(UUID, TEXT, INT, UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, UUID, INT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_student_unified_activity_history(UUID, TEXT, INT, UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, UUID, INT)
  TO service_role;

-- ============================================================================
-- 3. RPC: public.get_student_unified_subject_trends(...)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_student_unified_subject_trends(
  p_student_user_id UUID,
  p_exam_slug TEXT DEFAULT NULL,
  p_target_class INT DEFAULT NULL,
  p_activity_kind TEXT DEFAULT 'ALL',
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_per_subject_limit INT DEFAULT 12
)
RETURNS TABLE (
  subject_id TEXT,
  subject_slug TEXT,
  subject_name TEXT,
  display_order INT,
  id UUID,
  activity_kind TEXT,
  source_category TEXT,
  title TEXT,
  evaluated_at TIMESTAMPTZ,
  score_percentage NUMERIC,
  accuracy_percentage NUMERIC,
  question_count INT,
  correct_count INT,
  incorrect_count INT,
  unanswered_count INT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_exam_slug TEXT;
  v_activity_filter TEXT;
  v_per_limit INT;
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

  v_activity_filter := upper(COALESCE(NULLIF(btrim(p_activity_kind), ''), 'ALL'));
  IF v_activity_filter NOT IN ('ALL', 'MOCK_ONLY', 'PRACTICE_ONLY') THEN
    RAISE EXCEPTION 'Invalid activityKind filter "%"', v_activity_filter USING ERRCODE = 'P0400';
  END IF;

  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RAISE EXCEPTION 'fromDate must not be after toDate' USING ERRCODE = 'P0400';
  END IF;

  v_per_limit := COALESCE(p_per_subject_limit, 12);
  IF v_per_limit < 1 OR v_per_limit > 50 THEN
    RAISE EXCEPTION 'perSubjectLimit must be between 1 and 50' USING ERRCODE = 'P0400';
  END IF;

  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_student_user_id THEN
    RAISE EXCEPTION 'Cross-student unified subject trend access is forbidden' USING ERRCODE = 'P0403';
  END IF;

  RETURN QUERY
  WITH scoped_mocks AS (
    SELECT DISTINCT ON (ua.id)
      ua.id AS row_id,
      ua.paper_id AS p_id,
      tp.exam_id AS ex_id,
      tp.target_class AS t_class,
      tp.title AS p_title,
      CASE
        WHEN tp.paper_origin = 'GENERATED_MOCK' THEN 'GENERATED_MOCK'::text
        ELSE 'HISTORICAL_PAPER'::text
      END AS act_kind,
      COALESCE(ae.evaluated_at, ua.evaluated_at, ua.submitted_at) AS eval_at,
      ae.id AS eval_id
    FROM public.user_attempts ua
    JOIN public.test_papers tp ON tp.id = ua.paper_id
    LEFT JOIN public.exams e ON e.id = tp.exam_id
    JOIN public.attempt_evaluations ae
      ON ae.attempt_id = ua.id
     AND ae.is_current = true
    WHERE v_activity_filter IN ('ALL', 'MOCK_ONLY')
      AND ua.user_id = p_student_user_id
      AND (auth.uid() IS NULL OR ua.user_id = auth.uid())
      AND ua.status = 'EVALUATED'
      AND (v_exam_slug IS NULL OR LOWER(e.slug) = v_exam_slug)
      AND (p_target_class IS NULL OR tp.target_class = p_target_class)
      AND (p_from IS NULL OR COALESCE(ae.evaluated_at, ua.evaluated_at, ua.submitted_at) >= p_from)
      AND (p_to IS NULL OR COALESCE(ae.evaluated_at, ua.evaluated_at, ua.submitted_at) <= p_to)
    ORDER BY ua.id, ae.evaluation_revision DESC, ae.evaluated_at DESC
  ),
  mock_attributed_items AS (
    SELECT
      sm.row_id,
      sm.act_kind,
      sm.p_title,
      sm.eval_at,
      COALESCE(subj_direct.id, subj_fallback.id) AS resolved_subj_id,
      COALESCE(subj_direct.slug, subj_fallback.slug) AS resolved_subj_slug,
      COALESCE(subj_direct.name, subj_fallback.name) AS resolved_subj_name,
      COALESCE(subj_direct.display_order, subj_fallback.display_order)::int AS resolved_disp_order,
      aei.status AS item_status,
      COALESCE(aei.marks_awarded, 0)::numeric AS item_marks_awarded,
      COALESCE(aei.max_marks, 0)::numeric AS item_max_marks
    FROM scoped_mocks sm
    JOIN public.attempt_evaluation_items aei ON aei.evaluation_id = sm.eval_id
    LEFT JOIN public.question_versions qv_pinned ON qv_pinned.id = aei.question_version_id
    LEFT JOIN public.test_paper_questions tpq
      ON aei.question_version_id IS NULL
     AND tpq.paper_id = sm.p_id
     AND tpq.question_id = aei.question_id
    LEFT JOIN public.question_versions qv_tpq ON qv_tpq.id = tpq.question_version_id
    LEFT JOIN public.questions q_legacy
      ON aei.question_version_id IS NULL
     AND tpq.id IS NULL
     AND q_legacy.id = aei.question_id
     AND q_legacy.paper_id = sm.p_id
    LEFT JOIN public.question_versions qv_v1_raw
      ON q_legacy.id IS NOT NULL
     AND qv_v1_raw.question_id = aei.question_id
     AND qv_v1_raw.version_number = 1
    LEFT JOIN LATERAL (
      SELECT
        (
          q_legacy.id IS NOT NULL
          AND (
            qv_v1_raw.origin_source = 'SEED_IMPORT'
            OR NOT EXISTS (
              SELECT 1
              FROM public.question_versions qv_extra
              WHERE qv_extra.question_id = aei.question_id
                AND qv_extra.version_number <> 1
            )
          )
        ) AS is_verified_legacy
    ) leg_chk ON true
    LEFT JOIN public.exam_sections es
      ON es.id = COALESCE(
        qv_pinned.section_id,
        tpq.section_id,
        qv_tpq.section_id,
        CASE WHEN leg_chk.is_verified_legacy THEN qv_v1_raw.section_id ELSE NULL END
      )
    LEFT JOIN public.subjects subj_direct
      ON subj_direct.id = COALESCE(
        qv_pinned.subject_id,
        tpq.subject_id,
        qv_tpq.subject_id,
        CASE WHEN leg_chk.is_verified_legacy THEN qv_v1_raw.subject_id ELSE NULL END,
        es.subject_id
      )
    LEFT JOIN public.subjects subj_fallback
      ON subj_direct.id IS NULL
     AND (qv_pinned.id IS NOT NULL OR tpq.id IS NOT NULL OR leg_chk.is_verified_legacy)
     AND subj_fallback.exam_id = sm.ex_id
     AND subj_fallback.target_class = sm.t_class
     AND subj_fallback.slug = COALESCE(
       NULLIF(lower(regexp_replace(btrim(COALESCE(
         qv_pinned.section_name,
         tpq.section_name,
         qv_tpq.section_name,
         CASE WHEN leg_chk.is_verified_legacy THEN COALESCE(qv_v1_raw.section_name, q_legacy.section) ELSE NULL END,
         'General'
       )), '[^a-zA-Z0-9]+', '-', 'g')), ''),
       'general'
     )
    WHERE COALESCE(subj_direct.id, subj_fallback.id) IS NOT NULL
  ),
  mock_subject_points AS (
    SELECT
      mai.resolved_subj_id::text AS subject_id,
      mai.resolved_subj_slug AS subject_slug,
      mai.resolved_subj_name AS subject_name,
      mai.resolved_disp_order AS display_order,
      mai.row_id AS id,
      mai.act_kind AS activity_kind,
      'MOCK'::text AS source_category,
      mai.p_title AS title,
      mai.eval_at AS evaluated_at,
      CASE
        WHEN SUM(mai.item_max_marks) > 0
          THEN ROUND((SUM(mai.item_marks_awarded) / SUM(mai.item_max_marks)) * 100, 2)
        ELSE 0::numeric
      END AS score_percentage,
      CASE
        WHEN COUNT(*) FILTER (WHERE mai.item_status IN ('correct', 'incorrect')) > 0
          THEN ROUND(
            (COUNT(*) FILTER (WHERE mai.item_status = 'correct')::numeric /
             COUNT(*) FILTER (WHERE mai.item_status IN ('correct', 'incorrect'))::numeric) * 100,
            2
          )
        ELSE 0::numeric
      END AS accuracy_percentage,
      COUNT(*)::int AS question_count,
      COUNT(*) FILTER (WHERE mai.item_status = 'correct')::int AS correct_count,
      COUNT(*) FILTER (WHERE mai.item_status = 'incorrect')::int AS incorrect_count,
      COUNT(*) FILTER (WHERE mai.item_status = 'unanswered')::int AS unanswered_count
    FROM mock_attributed_items mai
    GROUP BY
      mai.resolved_subj_id,
      mai.resolved_subj_slug,
      mai.resolved_subj_name,
      mai.resolved_disp_order,
      mai.row_id,
      mai.act_kind,
      mai.p_title,
      mai.eval_at
  ),
  practice_subject_points AS (
    SELECT
      s.id::text AS subject_id,
      s.slug AS subject_slug,
      s.name AS subject_name,
      s.display_order::int AS display_order,
      sps.id,
      'SUBJECT_PRACTICE'::text AS activity_kind,
      'PRACTICE'::text AS source_category,
      (s.name || ' Practice')::text AS title,
      sps.evaluated_at,
      ROUND(COALESCE(sps.percentage, 0), 2) AS score_percentage,
      ROUND(COALESCE(sps.accuracy, 0), 2) AS accuracy_percentage,
      (COALESCE(sps.correct_count, 0) + COALESCE(sps.incorrect_count, 0) + COALESCE(sps.unanswered_count, 0))::int AS question_count,
      COALESCE(sps.correct_count, 0)::int AS correct_count,
      COALESCE(sps.incorrect_count, 0)::int AS incorrect_count,
      COALESCE(sps.unanswered_count, 0)::int AS unanswered_count
    FROM public.student_practice_sessions sps
    JOIN public.subjects s ON s.id = sps.subject_id
    LEFT JOIN public.exams e ON e.id = sps.exam_id
    WHERE v_activity_filter IN ('ALL', 'PRACTICE_ONLY')
      AND sps.user_id = p_student_user_id
      AND (auth.uid() IS NULL OR sps.user_id = auth.uid())
      AND sps.status = 'EVALUATED'
      AND (v_exam_slug IS NULL OR LOWER(e.slug) = v_exam_slug)
      AND (p_target_class IS NULL OR sps.target_class = p_target_class)
      AND (p_from IS NULL OR sps.evaluated_at >= p_from)
      AND (p_to IS NULL OR sps.evaluated_at <= p_to)
  ),
  combined_points AS (
    SELECT * FROM mock_subject_points
    UNION ALL
    SELECT * FROM practice_subject_points
  ),
  ranked_points AS (
    SELECT
      cp.*,
      ROW_NUMBER() OVER (
        PARTITION BY cp.subject_id
        ORDER BY cp.evaluated_at DESC, cp.activity_kind ASC, cp.id ASC
      ) AS rn
    FROM combined_points cp
  )
  SELECT
    rp.subject_id,
    rp.subject_slug,
    rp.subject_name,
    rp.display_order,
    rp.id,
    rp.activity_kind,
    rp.source_category,
    rp.title,
    rp.evaluated_at,
    rp.score_percentage,
    rp.accuracy_percentage,
    rp.question_count,
    rp.correct_count,
    rp.incorrect_count,
    rp.unanswered_count
  FROM ranked_points rp
  WHERE rp.rn <= v_per_limit
  ORDER BY rp.display_order ASC, rp.subject_slug ASC, rp.evaluated_at ASC, rp.activity_kind ASC, rp.id ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_unified_subject_trends(UUID, TEXT, INT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, INT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_student_unified_subject_trends(UUID, TEXT, INT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, INT)
  TO service_role;

COMMIT;
