-- Migration: 018_student_subject_analytics.sql
-- Description: Phase 3.3.2 Student Subject-wise Performance Analytics DB-side SQL RPCs
--   and covering index without modifying existing tables or grading records.
--
-- Subject Provenance Strategy:
--   1. Authoritative pinned path: attempt_evaluation_items.question_version_id ->
--      question_versions.subject_id (and exam_sections.subject_id) -> public.subjects.
--   2. Pinned paper snapshot path (when aei.question_version_id IS NULL):
--      test_paper_questions (tpq.paper_id, tpq.question_id) -> tpq.question_version_id
--      (or tpq snapshot subject/section columns without falling back to v1).
--   3. Verified legacy path (when aei.question_version_id IS NULL AND tpq.id IS NULL):
--      Only trusts public.questions (q_legacy.paper_id = sc.p_id) / version_number = 1
--      when the historical data model guarantees original-paper attribution
--      (question_versions v1 has origin_source = 'SEED_IMPORT', or the question has
--      only a single version). When an unpinned paper-question row has multiple
--      non-SEED_IMPORT versions (which may differ in subject), it is surfaced as an
--      explicit 'legacy:unattributed' ('Legacy / Unattributed Subject') bucket rather
--      than asserting an unverified subject.
--   4. Never reads answer keys or recalculates historical scores.
--
-- Security Model:
--   - SECURITY INVOKER with fixed search_path = public, pg_temp.
--   - Note: In production API calls executed via createPrivilegedServiceRoleClient
--     (service_role, which holds BYPASSRLS), auth.uid() is normally NULL; therefore
--     student authorization in that path is enforced by the authenticated API route +
--     actor-bound repository ownership check, not PostgreSQL RLS. When executed
--     directly as `authenticated`, auth.uid() AND table RLS enforce single-student
--     isolation.
--   - REVOKES EXECUTE from PUBLIC and anon; GRANTS EXECUTE only to authenticated and service_role.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ============================================================================
-- 1. Covering index for attempt_evaluation_items -> question_version_id joins
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_attempt_eval_items_eval_qv
  ON public.attempt_evaluation_items (evaluation_id, question_version_id, question_id);

-- ============================================================================
-- 2. RPC: public.get_student_subject_analytics_summary(...)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_student_subject_analytics_summary(
  p_student_user_id UUID,
  p_exam_slug TEXT DEFAULT NULL,
  p_target_class INT DEFAULT NULL,
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
  total_completed_attempts_in_scope INT,
  subject_id TEXT,
  subject_slug TEXT,
  subject_name TEXT,
  display_order INT,
  completed_attempts_count INT,
  total_questions INT,
  answered_questions INT,
  correct_count INT,
  incorrect_count INT,
  unanswered_count INT,
  total_marks_available NUMERIC,
  marks_obtained NUMERIC,
  accuracy_percentage NUMERIC,
  average_score_percentage NUMERIC,
  latest_attempt_id UUID,
  latest_paper_id UUID,
  latest_paper_title TEXT,
  latest_submitted_at TIMESTAMPTZ,
  latest_evaluated_at TIMESTAMPTZ,
  latest_marks_obtained NUMERIC,
  latest_total_marks_available NUMERIC,
  latest_score_percentage NUMERIC,
  latest_accuracy_percentage NUMERIC,
  best_attempt_id UUID,
  best_paper_id UUID,
  best_paper_title TEXT,
  best_submitted_at TIMESTAMPTZ,
  best_evaluated_at TIMESTAMPTZ,
  best_marks_obtained NUMERIC,
  best_total_marks_available NUMERIC,
  best_score_percentage NUMERIC,
  best_accuracy_percentage NUMERIC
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

  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RAISE EXCEPTION 'fromDate must not be after toDate' USING ERRCODE = 'P0400';
  END IF;

  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_student_user_id THEN
    RAISE EXCEPTION 'Cross-student subject analytics access is forbidden' USING ERRCODE = 'P0403';
  END IF;

  RETURN QUERY
  WITH scoped_completed AS (
    SELECT DISTINCT ON (ua.id)
      ua.id AS att_id,
      ua.paper_id AS p_id,
      tp.exam_id AS ex_id,
      tp.target_class AS t_class,
      tp.title AS p_title,
      ua.submitted_at AS sub_at,
      ae.id AS eval_id,
      ae.evaluated_at AS eval_at
    FROM public.user_attempts ua
    JOIN public.test_papers tp ON tp.id = ua.paper_id
    LEFT JOIN public.exams e ON e.id = tp.exam_id
    JOIN public.attempt_evaluations ae
      ON ae.attempt_id = ua.id
     AND ae.is_current = true
    WHERE ua.user_id = p_student_user_id
      AND (auth.uid() IS NULL OR ua.user_id = auth.uid())
      AND ua.status = 'EVALUATED'
      AND (v_exam_slug IS NULL OR LOWER(e.slug) = v_exam_slug)
      AND (p_target_class IS NULL OR tp.target_class = p_target_class)
      AND (p_from IS NULL OR COALESCE(ua.submitted_at, ae.evaluated_at) >= p_from)
      AND (p_to IS NULL OR COALESCE(ua.submitted_at, ae.evaluated_at) <= p_to)
    ORDER BY ua.id, ae.evaluation_revision DESC, ae.evaluated_at DESC
  ),
  scope_count AS (
    SELECT COUNT(*)::int AS total_completed
    FROM scoped_completed
  ),
  item_provenance AS (
    SELECT
      sc.att_id,
      sc.p_id,
      sc.p_title,
      sc.sub_at,
      sc.eval_at,
      aei.status AS item_status,
      COALESCE(aei.marks_awarded, 0)::numeric AS item_marks_awarded,
      COALESCE(aei.max_marks, 0)::numeric AS item_max_marks,
      CASE
        WHEN qv_pinned.id IS NOT NULL OR tpq.id IS NOT NULL OR leg_chk.is_verified_legacy THEN
          COALESCE(
            subj_direct.id::text,
            subj_fallback.id::text,
            'section:' || COALESCE(
              NULLIF(lower(regexp_replace(btrim(COALESCE(
                qv_pinned.section_name,
                tpq.section_name,
                qv_tpq.section_name,
                CASE WHEN leg_chk.is_verified_legacy THEN COALESCE(qv_v1_raw.section_name, q_legacy.section) ELSE NULL END,
                'General'
              )), '[^a-zA-Z0-9]+', '-', 'g')), ''),
              'general'
            )
          )
        ELSE 'legacy:unattributed'
      END AS r_subj_id,
      CASE
        WHEN qv_pinned.id IS NOT NULL OR tpq.id IS NOT NULL OR leg_chk.is_verified_legacy THEN
          COALESCE(
            subj_direct.slug,
            subj_fallback.slug,
            COALESCE(
              NULLIF(lower(regexp_replace(btrim(COALESCE(
                qv_pinned.section_name,
                tpq.section_name,
                qv_tpq.section_name,
                CASE WHEN leg_chk.is_verified_legacy THEN COALESCE(qv_v1_raw.section_name, q_legacy.section) ELSE NULL END,
                'General'
              )), '[^a-zA-Z0-9]+', '-', 'g')), ''),
              'general'
            )
          )
        ELSE 'legacy-unattributed'
      END AS r_subj_slug,
      CASE
        WHEN qv_pinned.id IS NOT NULL OR tpq.id IS NOT NULL OR leg_chk.is_verified_legacy THEN
          COALESCE(
            subj_direct.name,
            subj_fallback.name,
            NULLIF(btrim(COALESCE(
              qv_pinned.section_name,
              tpq.section_name,
              qv_tpq.section_name,
              CASE WHEN leg_chk.is_verified_legacy THEN COALESCE(qv_v1_raw.section_name, q_legacy.section) ELSE NULL END,
              'General'
            )), ''),
            'General'
          )
        ELSE 'Legacy / Unattributed Subject'
      END AS r_subj_name,
      CASE
        WHEN qv_pinned.id IS NOT NULL OR tpq.id IS NOT NULL OR leg_chk.is_verified_legacy
          THEN COALESCE(subj_direct.display_order, subj_fallback.display_order, 999)::int
        ELSE 9999
      END AS r_display_order
    FROM scoped_completed sc
    JOIN public.attempt_evaluation_items aei ON aei.evaluation_id = sc.eval_id
    LEFT JOIN public.question_versions qv_pinned
      ON qv_pinned.id = aei.question_version_id
    LEFT JOIN public.test_paper_questions tpq
      ON aei.question_version_id IS NULL
     AND tpq.paper_id = sc.p_id
     AND tpq.question_id = aei.question_id
    LEFT JOIN public.question_versions qv_tpq
      ON qv_tpq.id = tpq.question_version_id
    LEFT JOIN public.questions q_legacy
      ON aei.question_version_id IS NULL
     AND tpq.id IS NULL
     AND q_legacy.id = aei.question_id
     AND q_legacy.paper_id = sc.p_id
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
     AND subj_fallback.exam_id = sc.ex_id
     AND subj_fallback.target_class = sc.t_class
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
  ),
  per_attempt_subject AS (
    SELECT
      ip.att_id,
      ip.p_id,
      ip.p_title,
      ip.sub_at,
      ip.eval_at,
      ip.r_subj_id,
      ip.r_subj_slug,
      ip.r_subj_name,
      MIN(ip.r_display_order)::int AS disp_order,
      COUNT(*)::int AS q_cnt,
      COUNT(*) FILTER (WHERE ip.item_status = 'correct')::int AS c_cnt,
      COUNT(*) FILTER (WHERE ip.item_status = 'incorrect')::int AS i_cnt,
      COUNT(*) FILTER (WHERE ip.item_status = 'unanswered')::int AS u_cnt,
      ROUND(SUM(ip.item_marks_awarded), 2) AS m_obt,
      ROUND(SUM(ip.item_max_marks), 2) AS m_avail,
      CASE
        WHEN SUM(ip.item_max_marks) > 0
          THEN ROUND((SUM(ip.item_marks_awarded) / SUM(ip.item_max_marks)) * 100, 2)
        ELSE 0::numeric
      END AS s_pct,
      CASE
        WHEN (COUNT(*) FILTER (WHERE ip.item_status IN ('correct', 'incorrect'))) > 0
          THEN ROUND(
            (COUNT(*) FILTER (WHERE ip.item_status = 'correct')::numeric /
             COUNT(*) FILTER (WHERE ip.item_status IN ('correct', 'incorrect'))::numeric) * 100,
            2
          )
        ELSE 0::numeric
      END AS a_pct
    FROM item_provenance ip
    GROUP BY
      ip.att_id,
      ip.p_id,
      ip.p_title,
      ip.sub_at,
      ip.eval_at,
      ip.r_subj_id,
      ip.r_subj_slug,
      ip.r_subj_name
  ),
  ranked_attempt_subject AS (
    SELECT
      pas.*,
      ROW_NUMBER() OVER (
        PARTITION BY pas.r_subj_id
        ORDER BY COALESCE(pas.sub_at, pas.eval_at) DESC, pas.eval_at DESC, pas.att_id DESC
      ) AS rn_latest,
      ROW_NUMBER() OVER (
        PARTITION BY pas.r_subj_id
        ORDER BY pas.s_pct DESC, pas.a_pct DESC, pas.m_obt DESC, COALESCE(pas.sub_at, pas.eval_at) DESC, pas.att_id ASC
      ) AS rn_best
    FROM per_attempt_subject pas
  ),
  subject_agg AS (
    SELECT
      ras.r_subj_id,
      MIN(ras.r_subj_slug) AS subj_slug,
      MIN(ras.r_subj_name) AS subj_name,
      MIN(ras.disp_order)::int AS disp_order,
      COUNT(*)::int AS att_cnt,
      SUM(ras.q_cnt)::int AS q_sum,
      SUM(ras.c_cnt + ras.i_cnt)::int AS ans_sum,
      SUM(ras.c_cnt)::int AS c_sum,
      SUM(ras.i_cnt)::int AS i_sum,
      SUM(ras.u_cnt)::int AS u_sum,
      ROUND(SUM(ras.m_avail), 2) AS m_avail_sum,
      ROUND(SUM(ras.m_obt), 2) AS m_obt_sum,
      CASE
        WHEN SUM(ras.c_cnt + ras.i_cnt) > 0
          THEN ROUND((SUM(ras.c_cnt)::numeric / SUM(ras.c_cnt + ras.i_cnt)::numeric) * 100, 2)
        ELSE 0::numeric
      END AS acc_pct,
      COALESCE(ROUND(AVG(ras.s_pct), 2), 0::numeric) AS avg_s_pct
    FROM ranked_attempt_subject ras
    GROUP BY ras.r_subj_id
  )
  SELECT
    scnt.total_completed,
    sa.r_subj_id,
    sa.subj_slug,
    sa.subj_name,
    sa.disp_order,
    sa.att_cnt,
    sa.q_sum,
    sa.ans_sum,
    sa.c_sum,
    sa.i_sum,
    sa.u_sum,
    sa.m_avail_sum,
    sa.m_obt_sum,
    sa.acc_pct,
    sa.avg_s_pct,
    lat.att_id,
    lat.p_id,
    lat.p_title,
    lat.sub_at,
    lat.eval_at,
    lat.m_obt,
    lat.m_avail,
    lat.s_pct,
    lat.a_pct,
    bst.att_id,
    bst.p_id,
    bst.p_title,
    bst.sub_at,
    bst.eval_at,
    bst.m_obt,
    bst.m_avail,
    bst.s_pct,
    bst.a_pct
  FROM scope_count scnt
  JOIN subject_agg sa ON true
  LEFT JOIN ranked_attempt_subject lat
    ON lat.r_subj_id = sa.r_subj_id AND lat.rn_latest = 1
  LEFT JOIN ranked_attempt_subject bst
    ON bst.r_subj_id = sa.r_subj_id AND bst.rn_best = 1
  ORDER BY sa.disp_order ASC, sa.subj_name ASC;
END;
$$;

COMMENT ON FUNCTION public.get_student_subject_analytics_summary(UUID, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ) IS
  'SECURITY INVOKER subject-wise summary analytics over persisted completed evaluations and pinned question-version provenance.';

REVOKE ALL ON FUNCTION public.get_student_subject_analytics_summary(UUID, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_subject_analytics_summary(UUID, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated, service_role;

-- ============================================================================
-- 3. RPC: public.get_student_subject_trends(...)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_student_subject_trends(
  p_student_user_id UUID,
  p_exam_slug TEXT DEFAULT NULL,
  p_target_class INT DEFAULT NULL,
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_limit INT DEFAULT 20
)
RETURNS TABLE (
  attempt_id UUID,
  paper_id UUID,
  paper_title TEXT,
  exam_slug TEXT,
  exam_name TEXT,
  target_class INT,
  completed_at TIMESTAMPTZ,
  subject_id TEXT,
  subject_slug TEXT,
  subject_name TEXT,
  display_order INT,
  marks_obtained NUMERIC,
  total_marks_available NUMERIC,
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
  v_limit INT;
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

  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RAISE EXCEPTION 'fromDate must not be after toDate' USING ERRCODE = 'P0400';
  END IF;

  v_limit := COALESCE(p_limit, 20);
  IF v_limit < 1 OR v_limit > 50 THEN
    RAISE EXCEPTION 'trendLimit must be between 1 and 50' USING ERRCODE = 'P0400';
  END IF;

  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_student_user_id THEN
    RAISE EXCEPTION 'Cross-student subject trend access is forbidden' USING ERRCODE = 'P0403';
  END IF;

  RETURN QUERY
  WITH scoped_completed AS (
    SELECT DISTINCT ON (ua.id)
      ua.id AS att_id,
      ua.paper_id AS p_id,
      tp.exam_id AS ex_id,
      tp.target_class AS t_class,
      tp.title AS p_title,
      e.slug AS ex_slug,
      e.name AS ex_name,
      COALESCE(ua.submitted_at, ae.evaluated_at) AS comp_at,
      ae.id AS eval_id
    FROM public.user_attempts ua
    JOIN public.test_papers tp ON tp.id = ua.paper_id
    LEFT JOIN public.exams e ON e.id = tp.exam_id
    JOIN public.attempt_evaluations ae
      ON ae.attempt_id = ua.id
     AND ae.is_current = true
    WHERE ua.user_id = p_student_user_id
      AND (auth.uid() IS NULL OR ua.user_id = auth.uid())
      AND ua.status = 'EVALUATED'
      AND (v_exam_slug IS NULL OR LOWER(e.slug) = v_exam_slug)
      AND (p_target_class IS NULL OR tp.target_class = p_target_class)
      AND (p_from IS NULL OR COALESCE(ua.submitted_at, ae.evaluated_at) >= p_from)
      AND (p_to IS NULL OR COALESCE(ua.submitted_at, ae.evaluated_at) <= p_to)
    ORDER BY ua.id, ae.evaluation_revision DESC, ae.evaluated_at DESC
  ),
  bounded_recent AS (
    SELECT sc.*
    FROM scoped_completed sc
    WHERE EXISTS (
      SELECT 1 FROM public.attempt_evaluation_items aei_chk WHERE aei_chk.evaluation_id = sc.eval_id
    )
    ORDER BY sc.comp_at DESC, sc.att_id DESC
    LIMIT v_limit
  ),
  item_provenance AS (
    SELECT
      br.att_id,
      br.p_id,
      br.p_title,
      br.ex_slug,
      br.ex_name,
      br.t_class,
      br.comp_at,
      aei.status AS item_status,
      COALESCE(aei.marks_awarded, 0)::numeric AS item_marks_awarded,
      COALESCE(aei.max_marks, 0)::numeric AS item_max_marks,
      CASE
        WHEN qv_pinned.id IS NOT NULL OR tpq.id IS NOT NULL OR leg_chk.is_verified_legacy THEN
          COALESCE(
            subj_direct.id::text,
            subj_fallback.id::text,
            'section:' || COALESCE(
              NULLIF(lower(regexp_replace(btrim(COALESCE(
                qv_pinned.section_name,
                tpq.section_name,
                qv_tpq.section_name,
                CASE WHEN leg_chk.is_verified_legacy THEN COALESCE(qv_v1_raw.section_name, q_legacy.section) ELSE NULL END,
                'General'
              )), '[^a-zA-Z0-9]+', '-', 'g')), ''),
              'general'
            )
          )
        ELSE 'legacy:unattributed'
      END AS r_subj_id,
      CASE
        WHEN qv_pinned.id IS NOT NULL OR tpq.id IS NOT NULL OR leg_chk.is_verified_legacy THEN
          COALESCE(
            subj_direct.slug,
            subj_fallback.slug,
            COALESCE(
              NULLIF(lower(regexp_replace(btrim(COALESCE(
                qv_pinned.section_name,
                tpq.section_name,
                qv_tpq.section_name,
                CASE WHEN leg_chk.is_verified_legacy THEN COALESCE(qv_v1_raw.section_name, q_legacy.section) ELSE NULL END,
                'General'
              )), '[^a-zA-Z0-9]+', '-', 'g')), ''),
              'general'
            )
          )
        ELSE 'legacy-unattributed'
      END AS r_subj_slug,
      CASE
        WHEN qv_pinned.id IS NOT NULL OR tpq.id IS NOT NULL OR leg_chk.is_verified_legacy THEN
          COALESCE(
            subj_direct.name,
            subj_fallback.name,
            NULLIF(btrim(COALESCE(
              qv_pinned.section_name,
              tpq.section_name,
              qv_tpq.section_name,
              CASE WHEN leg_chk.is_verified_legacy THEN COALESCE(qv_v1_raw.section_name, q_legacy.section) ELSE NULL END,
              'General'
            )), ''),
            'General'
          )
        ELSE 'Legacy / Unattributed Subject'
      END AS r_subj_name,
      CASE
        WHEN qv_pinned.id IS NOT NULL OR tpq.id IS NOT NULL OR leg_chk.is_verified_legacy
          THEN COALESCE(subj_direct.display_order, subj_fallback.display_order, 999)::int
        ELSE 9999
      END AS r_display_order
    FROM bounded_recent br
    JOIN public.attempt_evaluation_items aei ON aei.evaluation_id = br.eval_id
    LEFT JOIN public.question_versions qv_pinned
      ON qv_pinned.id = aei.question_version_id
    LEFT JOIN public.test_paper_questions tpq
      ON aei.question_version_id IS NULL
     AND tpq.paper_id = br.p_id
     AND tpq.question_id = aei.question_id
    LEFT JOIN public.question_versions qv_tpq
      ON qv_tpq.id = tpq.question_version_id
    LEFT JOIN public.questions q_legacy
      ON aei.question_version_id IS NULL
     AND tpq.id IS NULL
     AND q_legacy.id = aei.question_id
     AND q_legacy.paper_id = br.p_id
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
     AND subj_fallback.exam_id = br.ex_id
     AND subj_fallback.target_class = br.t_class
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
  )
  SELECT
    ip.att_id,
    ip.p_id,
    ip.p_title,
    ip.ex_slug,
    ip.ex_name,
    ip.t_class,
    ip.comp_at,
    ip.r_subj_id,
    ip.r_subj_slug,
    ip.r_subj_name,
    MIN(ip.r_display_order)::int,
    ROUND(SUM(ip.item_marks_awarded), 2),
    ROUND(SUM(ip.item_max_marks), 2),
    CASE
      WHEN SUM(ip.item_max_marks) > 0
        THEN ROUND((SUM(ip.item_marks_awarded) / SUM(ip.item_max_marks)) * 100, 2)
      ELSE 0::numeric
    END,
    CASE
      WHEN COUNT(*) FILTER (WHERE ip.item_status IN ('correct', 'incorrect')) > 0
        THEN ROUND(
          (COUNT(*) FILTER (WHERE ip.item_status = 'correct')::numeric /
           COUNT(*) FILTER (WHERE ip.item_status IN ('correct', 'incorrect'))::numeric) * 100,
          2
        )
      ELSE 0::numeric
    END,
    COUNT(*)::int,
    COUNT(*) FILTER (WHERE ip.item_status = 'correct')::int,
    COUNT(*) FILTER (WHERE ip.item_status = 'incorrect')::int,
    COUNT(*) FILTER (WHERE ip.item_status = 'unanswered')::int
  FROM item_provenance ip
  GROUP BY
    ip.att_id,
    ip.p_id,
    ip.p_title,
    ip.ex_slug,
    ip.ex_name,
    ip.t_class,
    ip.comp_at,
    ip.r_subj_id,
    ip.r_subj_slug,
    ip.r_subj_name
  ORDER BY ip.comp_at ASC, ip.att_id ASC, MIN(ip.r_display_order) ASC, ip.r_subj_name ASC;
END;
$$;

COMMENT ON FUNCTION public.get_student_subject_trends(UUID, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ, INT) IS
  'SECURITY INVOKER chronological bounded trend RPC over persisted completed evaluations and pinned question-version provenance.';

REVOKE ALL ON FUNCTION public.get_student_subject_trends(UUID, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_subject_trends(UUID, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ, INT) TO authenticated, service_role;

COMMIT;
