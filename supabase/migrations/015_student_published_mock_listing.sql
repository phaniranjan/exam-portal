-- Migration: 015_student_published_mock_listing.sql
-- Description: Phase 3.2.1 Student Mock Listing contract & test_papers visibility RLS hardening.
--
-- Security Model:
--   1. Tighten public.test_papers SELECT RLS policy so published papers with
--      is_student_visible = false cannot be queried directly by anon/authenticated,
--      while preserving access to visible historical papers (is_student_visible = true).
--   2. Introduce SECURITY INVOKER RPC public.list_published_mock_summaries() returning
--      explicit student-safe generated-mock metadata and DB-aggregated question counts,
--      excluding draft, hidden, historical, and zero-question papers.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Enforce student visibility at the test_papers RLS boundary
DROP POLICY IF EXISTS "Allow public read access to published test papers" ON public.test_papers;
CREATE POLICY "Allow public read access to published test papers"
  ON public.test_papers
  FOR SELECT
  USING (
    is_published = true
    AND is_student_visible = true
  );

-- 2. Student-safe generated mock catalog RPC (SECURITY INVOKER, explicit columns only)
CREATE OR REPLACE FUNCTION public.list_published_mock_summaries()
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
  language_code TEXT,
  shuffle_questions BOOLEAN,
  shuffle_options BOOLEAN,
  negative_marking_enabled BOOLEAN,
  is_published BOOLEAN,
  published_at TIMESTAMPTZ,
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
    tp.language_code,
    tp.shuffle_questions,
    tp.shuffle_options,
    tp.negative_marking_enabled,
    tp.is_published,
    tp.published_at,
    COUNT(DISTINCT tpq.id)::INT AS question_count
  FROM public.test_papers tp
  LEFT JOIN public.exams e ON e.id = tp.exam_id
  JOIN public.test_paper_questions tpq ON tpq.paper_id = tp.id
  WHERE tp.paper_origin = 'GENERATED_MOCK'
    AND tp.is_published = true
    AND tp.is_student_visible = true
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
    tp.language_code,
    tp.shuffle_questions,
    tp.shuffle_options,
    tp.negative_marking_enabled,
    tp.is_published,
    tp.published_at
  HAVING COUNT(DISTINCT tpq.id) > 0
  ORDER BY COALESCE(tp.published_at, tp.created_at) DESC, tp.created_at DESC;
$$;

COMMENT ON FUNCTION public.list_published_mock_summaries() IS
  'SECURITY INVOKER catalog RPC returning published student-visible GENERATED_MOCK summaries with pinned question counts under Stage B RLS.';

REVOKE ALL ON FUNCTION public.list_published_mock_summaries() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_published_mock_summaries() TO anon, authenticated, service_role;

COMMIT;
