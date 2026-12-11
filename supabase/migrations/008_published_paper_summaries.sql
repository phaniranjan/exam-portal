-- Migration: 008_published_paper_summaries.sql
-- Description: Database-side question count aggregation for published exam papers.
--   Replaces loading question rows into Node memory for student dashboard catalog summaries.
--   Exposes only published paper metadata and counts, excluding unpublished drafts.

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

COMMIT;
