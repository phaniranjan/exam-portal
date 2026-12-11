-- Migration: 008_published_paper_summaries.sql
-- Description: Database-side question count aggregation for published exam papers.
--   Replaces loading question rows into Node memory for student dashboard catalog summaries.
--   Exposes only published paper metadata and counts, excluding unpublished drafts.
--
-- Security Model:
--   - Declared explicitly as SECURITY INVOKER so PostgreSQL enforces caller privileges
--     and Row Level Security (001 + 004 Stage B) rather than escalating permissions:
--       * public.exams: SELECT granted to anon/authenticated, RLS USING (true)
--       * public.test_papers: SELECT granted to anon/authenticated, RLS USING (is_published = true)
--       * public.questions: column-level SELECT (including id, paper_id) granted to
--         anon/authenticated, RLS requiring published parent paper; protected question
--         columns and answer-key tables remain revoked from anon/authenticated.
--   - Also filters WHERE tp.is_published = true explicitly so even service_role (BYPASSRLS)
--     never includes unpublished draft papers in published catalog summaries.
--   - Fixes search_path = public, pg_temp and revokes default PUBLIC execution.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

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

COMMENT ON FUNCTION public.list_published_paper_summaries() IS
  'SECURITY INVOKER catalog summary RPC returning published papers and question counts under Stage B RLS/column privileges without answer-key access.';

REVOKE ALL ON FUNCTION public.list_published_paper_summaries() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_published_paper_summaries() TO anon, authenticated, service_role;

COMMIT;
