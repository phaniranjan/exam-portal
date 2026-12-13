-- Clean rollback for 015_student_published_mock_listing.sql
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DROP FUNCTION IF EXISTS public.list_published_mock_summaries();

DROP POLICY IF EXISTS "Allow public read access to published test papers" ON public.test_papers;
CREATE POLICY "Allow public read access to published test papers"
  ON public.test_papers
  FOR SELECT
  USING (is_published = true);

COMMIT;
